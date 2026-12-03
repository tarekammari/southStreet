import { t, lang, setLang, LANGS, applyDir } from './i18n.js';
import * as K from './kcrypto.js';
import * as S from './store.js';
import { Call } from './rtc.js';
import { icon } from './icons.js';
import { qrSvg } from './qr.js';
import { startSharpen, sharpenSupported } from './sharpen.js';

// ---------------------------------------------------------------- helpers
const $ = (s, el = document) => el.querySelector(s);
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(3)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const rid = () => K.b64u(crypto.getRandomValues(new Uint8Array(12)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtTime = (ts) => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(ts);
function fmtDay(ts) {
  const d = new Date(ts), n = new Date();
  const day = (x) => Math.floor((x - x.getTimezoneOffset() * 60000) / 864e5);
  const diff = day(n) - day(d);
  if (diff === 0) return t('today');
  if (diff === 1) return t('yesterday');
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: diff > 300 ? 'numeric' : undefined }).format(d);
}
const fmtDur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
function toast(text) {
  const el = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(el);
  setTimeout(() => el.classList.add('out'), 2600);
  setTimeout(() => el.remove(), 3000);
}

async function api(path, { method = 'GET', body, raw } = {}) {
  const headers = { 'x-kovo': '1' };
  if (st.device) headers['x-kovo-device'] = st.device.id;
  if (body !== undefined && !raw) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method, headers, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) { const e = new Error(data?.error || r.status); e.status = r.status; e.code = data?.error; throw e; }
  return data;
}

// ---------------------------------------------------------------- state
const st = {
  me: null, device: null, contacts: new Map(), requests: [], chats: new Map(), active: null,
  call: null, incoming: null, ice: null, keyCache: new Map(), typing: new Map(), filter: '', online: true,
};
const app = () => $('#app');

function avatar(u, size = 44) {
  const name = u?.name || u?.email || '?';
  const el = h('div', { class: 'av', style: `--s:${size}px;--h:${[...(u?.id || name)].reduce((a, c) => a + c.charCodeAt(0), 0) % 360}` });
  if (u?.picture) el.append(h('img', { src: u.picture, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' }));
  else el.append(name.trim().slice(0, 1).toUpperCase());
  if (u?.online) el.append(h('i', { class: 'dot' }));
  return el;
}

// ---------------------------------------------------------------- splash
// The logo is drawn in dots until the app reaches the server; then the dots become the solid logo.
function splashConnected() {
  const s = $('#splash');
  if (!s || s.dataset.done) return;
  s.dataset.done = '1';
  s.firstElementChild.classList.add('on');
  setTimeout(() => s.classList.add('out'), 700);
  setTimeout(() => s.remove(), 1100);
}
function splashHide() {
  const s = $('#splash');
  if (!s || s.dataset.done) return;
  s.dataset.done = '1';
  s.classList.add('out');
  setTimeout(() => s.remove(), 400);
}
const brandmark = (connected, extra = '') => h('div', { class: 'brandmark' + (connected ? ' on' : '') + (extra ? ' ' + extra : '') },
  h('img', { class: 'dots', src: '/static/logo-dots.svg', alt: '' }), h('img', { class: 'solid', src: '/static/logo.svg', alt: 'KOVO' }));

// ---------------------------------------------------------------- updates
// Checked when the app is opened (and when it comes back to the screen after a while): the server says which
// version it runs; if this page is older, it restarts on the new one while the logo shows, or offers a
// "Restart" bar if you are already using it (never in the middle of a call).
const PAGE_BUILD = document.querySelector('meta[name="kovo-build"]')?.content || '';
function newerVersion(build) { return !!(build && PAGE_BUILD && !PAGE_BUILD.startsWith('__') && build !== PAGE_BUILD); }
function onVersion(build) {
  if (!newerVersion(build)) return;
  navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
  let recent = 0;
  try { recent = Number(sessionStorage.getItem('kovo-upd') || 0); } catch { /* ignore */ }
  const s = $('#splash');
  if (s && !s.dataset.done && !st.call && Date.now() - recent > 30_000) {
    try { sessionStorage.setItem('kovo-upd', String(Date.now())); } catch { /* ignore */ }
    location.reload();
  } else showUpdateBar();
}
function registerWorker() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (hiddenAt && Date.now() - hiddenAt > 10 * 60_000) api('/api/me').then((m) => onVersion(m.build)).catch(() => {});
});
function showUpdateBar() {
  if ($('.update-bar')) return;
  const bar = h('div', { class: 'update-bar', role: 'status' }, icon('download'), h('span', {}, t('update_ready')),
    h('button', { class: 'btn primary sm', onclick: () => { if (st.call) return toast(t('update_after_call')); location.reload(); } }, t('update_now')),
    h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => bar.remove() }, icon('x')));
  document.body.append(bar);
}

// ---------------------------------------------------------------- appearance (light by default)
const THEMES = ['light', 'dark', 'auto'];
function themePref() { try { return localStorage.getItem('kovo-theme') || 'light'; } catch { return 'light'; } }
function applyTheme(pref = themePref()) {
  const dark = pref === 'dark' || (pref === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b0d12' : '#ffffff');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (themePref() === 'auto') applyTheme(); });
applyTheme();
// Ringtone choice: tapping one plays it and keeps it (also for the Android app, which rings while closed).
function ringPicker() {
  const wrap = h('div', { class: 'langs' });
  const draw = () => wrap.replaceChildren(...RINGS.map((k) => h('button', { class: k === ringPref() ? 'on' : '', onclick: () => {
    try { localStorage.setItem('kovo-ring', k); } catch { /* ignore */ }
    try { window.KovoAndroid?.setRingtone?.(k); } catch { /* older app */ }
    playRing(k, false).catch(() => {}); draw();
  } }, t('ring_' + k))));
  draw();
  return wrap;
}

// Sharpen video (beta): on by default where the phone's graphics chip can do it.
const sharpenOn = () => { try { return localStorage.getItem('kovo-sharpen') !== '0'; } catch { return true; } };
function sharpenToggle() {
  if (!sharpenSupported()) return null;
  const box = h('input', { type: 'checkbox', checked: sharpenOn(), onchange: (e) => { try { localStorage.setItem('kovo-sharpen', e.target.checked ? '1' : '0'); } catch { /* ignore */ } } });
  return h('label', { class: 'switch-row' }, h('span', {}, h('b', {}, t('sharpen')), h('small', {}, t('sharpen_text'))), box);
}

function themePicker() {
  const wrap = h('div', { class: 'langs' });
  const draw = () => wrap.replaceChildren(...THEMES.map((k) => h('button', { class: k === themePref() ? 'on' : '', onclick: () => {
    try { localStorage.setItem('kovo-theme', k); } catch { /* ignore */ }
    applyTheme(k); draw();
  } }, t('theme_' + k))));
  draw();
  return wrap;
}

// ---------------------------------------------------------------- invite links (?add=<id>&k=<key>)
// Opened before signing in (or before accepting the terms), the invite waits here for up to a day.
// The Android app opens KOVO with ?answer=<call id> when "Answer" is tapped on its ringing screen.
const launch = new URLSearchParams(location.search);
st.autoAnswer = launch.get('answer') ? { id: launch.get('answer').slice(0, 40), until: Date.now() + 60_000 } : null;
if (launch.get('answer') || launch.get('chat')) {
  st.openChatOnStart = launch.get('chat')?.slice(0, 40) || null;
  history.replaceState(null, '', '/');
}

// KOVO Android app: hand its push token to the server so the phone rings while KOVO is closed.
function androidPush() {
  const A = window.KovoAndroid;
  if (!A || !st.device) return;
  const send = (tok) => { if (tok) api('/api/push', { method: 'POST', body: { token: tok, device: st.device.id } }).catch(() => {}); };
  window.kovoPushToken = send;
  try { send(A.pushToken()); } catch { /* old app */ }
  try { A.setRingtone?.(ringPref()); } catch { /* old app */ }
}

function keepInvite() {
  const qs = new URLSearchParams(location.search), id = qs.get('add');
  if (!id) return;
  try { localStorage.setItem('kovo-invite', JSON.stringify({ id: id.slice(0, 40), k: (qs.get('k') || '').slice(0, 16), ts: Date.now() })); } catch { /* ignore */ }
  history.replaceState(null, '', '/');
}
function takeInvite() {
  try {
    const v = JSON.parse(localStorage.getItem('kovo-invite') || 'null');
    localStorage.removeItem('kovo-invite');
    return v && Date.now() - v.ts < 864e5 ? v : null;
  } catch { return null; }
}

// ---------------------------------------------------------------- version
// KOVO's version: it changes with every update of KOVO (shown under the logo).
const appVersion = () => $('meta[name=kovo-version]')?.content || '';
// The installed Android app's own version (only changes when a new app is installed).
const apkVersion = () => { try { return window.KovoAndroid?.version?.() || ''; } catch { return ''; } };
// After an update: say so once ("KOVO updated to v1.0.5").
function announceUpdate() {
  let seen = '';
  try { seen = localStorage.getItem('kovo-seen-version') || ''; localStorage.setItem('kovo-seen-version', appVersion()); } catch { return; }
  if (seen && seen !== appVersion()) setTimeout(() => toast(t('updated_to').replace('{v}', appVersion())), 1200);
}
const verNum = (v) => String(v || '').split('.').map((x) => parseInt(x, 10) || 0);
function olderThan(a, b) {
  const x = verNum(a), y = verNum(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
}
{ const sv = $('#splash-ver'); if (sv) sv.textContent = 'v' + appVersion(); }
// The Android app checks, each time it opens, whether a newer app is on offer.
function checkAppUpdate(me) {
  const A = window.KovoAndroid;
  if (!A || !me.android_version || !olderThan(apkVersion(), me.android_version) || $('.update-bar')) return;
  const bar = h('div', { class: 'update-bar', role: 'status' }, icon('download'),
    h('span', {}, t('app_update').replace('{v}', me.android_version)),
    h('a', { class: 'btn primary sm', href: '/download/kovo.apk' }, t('update_app')),
    h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => bar.remove() }, icon('x')));
  document.body.append(bar);
}

// ---------------------------------------------------------------- boot
async function boot() {
  applyDir();
  registerWorker();
  let me;
  try { me = await api('/api/me'); } catch { return renderOffline(); }
  onVersion(me.build);
  checkAppUpdate(me);
  announceUpdate();
  keepInvite();
  if (!me.user) { renderLogin(me); return splashConnected(); }
  st.me = me.user;
  st.androidApk = !!me.android_apk;
  if (me.user.terms_version < me.terms_version) { renderTerms(me.terms_version); return splashConnected(); }
  await ensureDevice();
  for (const c of await S.allChats()) st.chats.set(c.id, c);
  await loadContacts();
  renderMain();
  connect();
  setTimeout(splashHide, 5000);   // no live connection yet: open the app anyway; the header logo stays dotted
  androidPush();
  if (st.openChatOnStart && st.contacts.has(st.openChatOnStart)) openChat(st.openChatOnStart);
  const pend = takeInvite();
  if (pend && pend.id !== st.me.id) addContact({ id: pend.id, invite: pend.k || undefined });
}

function renderOffline() {
  splashHide();
  app().replaceChildren(h('div', { class: 'center offline-screen' }, brandmark(false), h('p', { class: 'muted' }, t('offline_banner'))));
  setTimeout(boot, 3000);
}

function renderLogin(me) {
  const err = new URLSearchParams(location.search).get('e');
  const dev = me.dev_login ? h('form', { class: 'devform', onsubmit: (e) => { e.preventDefault(); location.href = '/auth/dev?email=' + encodeURIComponent(e.target.email.value); } },
    h('input', { name: 'email', type: 'email', placeholder: 'name@example.com', required: true }), h('button', { class: 'btn ghost' }, t('dev_signin'))) : null;
  app().replaceChildren(h('div', { class: 'welcome' },
    h('div', { class: 'welcome-card' },
      h('img', { class: 'wordmark', src: '/static/logo.svg', alt: 'KOVO' }),
      h('p', { class: 'muted' }, t('tagline')),
      err ? h('p', { class: 'error' }, err === 'disabled' ? 'Account disabled.' : 'Sign-in was cancelled. Try again.') : null,
      me.google ? h('a', { class: 'btn google', href: '/auth/google' }, h('span', { class: 'g' }), t('signin_google')) : null,
      me.google && me.email_login ? h('div', { class: 'or' }, h('span', {}, t('or'))) : null,
      me.email_login ? emailForm() : null,
      !me.google && !me.email_login && !me.dev_login ? h('p', { class: 'note' }, icon('clock'), t('signin_soon')) : null,
      dev,
      h('p', { class: 'note' }, icon('lock'), t('secure_note')),
      langPicker(),
      h('p', { class: 'legal' }, h('a', { href: '/terms' }, t('terms_read'))),
    )));
}

// Sign in with e-mail: KOVO sends a one-time link; opening it signs this person in (and creates the account).
function emailForm() {
  const input = h('input', { name: 'email', type: 'email', inputmode: 'email', autocomplete: 'email', placeholder: t('email_ph'), required: true });
  const btn = h('button', { class: 'btn primary' }, icon('send'), t('email_send'));
  const msg = h('p', { class: 'muted small', role: 'status' });
  const form = h('form', { class: 'devform', onsubmit: async (e) => {
    e.preventDefault();
    btn.disabled = true; msg.className = 'muted small'; msg.textContent = '';
    try {
      await api('/api/login/email', { method: 'POST', body: { email: input.value.trim(), lang } });
      form.replaceChildren(h('div', { class: 'sent' }, icon('check2'), h('p', {}, t('email_sent').replace('{email}', input.value.trim()))),
        h('button', { type: 'button', class: 'btn ghost', onclick: () => form.replaceWith(emailForm()) }, t('email_again')));
    } catch (err) {
      btn.disabled = false; msg.className = 'error small';
      msg.textContent = t(err.status === 429 ? 'email_wait' : err.code === 'email' ? 'email_bad' : 'email_fail');
    }
  } }, input, btn, msg);
  return form;
}

function langPicker() {
  return h('div', { class: 'langs' }, Object.entries(LANGS).map(([k, v]) =>
    h('button', { class: k === lang ? 'on' : '', onclick: () => { setLang(k); boot(); } }, v)));
}

function renderTerms(version) {
  const check = h('input', { type: 'checkbox', id: 'tc' });
  const btn = h('button', { class: 'btn primary', disabled: true, onclick: async () => {
    btn.disabled = true;
    await api('/api/terms', { method: 'POST', body: { version } });
    boot();
  } }, t('terms_accept'));
  check.onchange = () => { btn.disabled = !check.checked; };
  app().replaceChildren(h('div', { class: 'welcome' }, h('div', { class: 'welcome-card terms' },
    h('div', { class: 'logo' }), h('h1', {}, t('terms_title')), h('p', {}, t('terms_intro')),
    h('ol', {}, ['terms_1', 'terms_2', 'terms_3', 'terms_4'].map((k) => h('li', {}, t(k)))),
    h('p', {}, h('a', { href: '/terms', target: '_blank' }, t('terms_read'))),
    h('label', { class: 'check', for: 'tc' }, check, t('terms_check')),
    btn, langPicker())));
}

// ---------------------------------------------------------------- this device's keys
async function ensureDevice(force = false) {
  const key = 'device:' + st.me.id;
  let d = force ? null : await S.kvGet(key);
  if (d) {
    try { const mine = (await api('/api/devices')).devices; if (!mine.find((x) => x.id === d.id)) d = null; } catch (e) { if (e.status !== 409) throw e; d = null; }
  }
  if (!d) {
    const keys = await K.newDeviceKeys();
    const label = /Android/.test(navigator.userAgent) ? 'Android' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : /Windows/.test(navigator.userAgent) ? 'Windows' : /Mac/.test(navigator.userAgent) ? 'Mac' : 'Device';
    st.device = null;
    const { id } = await api('/api/devices', { method: 'POST', body: { ecdh_pub: keys.ecdhPub, sign_pub: keys.signPub, label } });
    d = { id, ecdh: keys.ecdh, sign: keys.sign, ecdhPub: keys.ecdhPub, signPub: keys.signPub };
    await S.kvSet(key, d);
  }
  st.device = d;
}

async function devicesOf(userId, fresh = false) {
  const c = st.keyCache.get(userId);
  if (!fresh && c && Date.now() - c.at < 60_000) return c.devices;
  const { devices } = await api('/api/keys/' + encodeURIComponent(userId));
  st.keyCache.set(userId, { at: Date.now(), devices });
  // Trust on first use: remember each device's signing key; a new device is shown in the chat.
  const known = (await S.getPeer(userId)) || { id: userId, keys: {} };
  let changed = false;
  for (const d of devices) {
    if (!known.keys[d.id]) { if (Object.keys(known.keys).length && userId !== st.me.id) changed = true; known.keys[d.id] = d.sign_pub; }
  }
  await S.putPeer(known);
  if (changed) await addLocal(userId, { t: 'notice', text: t('key_changed') });
  return devices;
}

/** Seal one payload for every device that should get it and hand the envelopes to the relay. */
async function sendTo(peerId, kind, payload, { only, exclude, ring, self = kind === 'msg' || kind === 'rcpt' } = {}) {
  const peerDevs = await devicesOf(peerId);
  const myDevs = self && peerId !== st.me.id ? (await devicesOf(st.me.id)).filter((d) => d.id !== st.device.id) : [];
  let targets = [...peerDevs, ...myDevs].filter((d) => d.id !== st.device.id);
  if (only) targets = targets.filter((d) => d.id === only);
  if (exclude) targets = targets.filter((d) => d.id !== exclude);
  if (!targets.length) return { delivered: 0 };
  const body = { ...payload, peer: peerId };
  const envelopes = await Promise.all(targets.map(async (d) => ({
    device: d.id, sealed: await K.seal(body, { toEcdhPub: d.ecdh_pub, signKey: st.device.sign.privateKey, from: st.device.id, to: d.id }),
  })));
  const r = await api('/api/send', { method: 'POST', body: { to: peerId, kind, envelopes, ring } });
  // The relay tells us the receiver's current devices: if one appeared, seal for it too.
  if (!only && r.devices && r.devices.some((id) => !peerDevs.find((d) => d.id === id))) {
    const fresh = await devicesOf(peerId, true);
    const missing = fresh.filter((d) => !peerDevs.find((x) => x.id === d.id) && d.id !== exclude);
    if (missing.length) {
      const env2 = await Promise.all(missing.map(async (d) => ({ device: d.id, sealed: await K.seal(body, { toEcdhPub: d.ecdh_pub, signKey: st.device.sign.privateKey, from: st.device.id, to: d.id }) })));
      await api('/api/send', { method: 'POST', body: { to: peerId, kind, envelopes: env2 } });
    }
  }
  return r;
}

// ---------------------------------------------------------------- live connection
let es, queue = Promise.resolve(), acks = [], ackTimer;
function connect() {
  es?.close();
  setOnline(false);
  es = new EventSource('/api/stream?device=' + encodeURIComponent(st.device.id));
  es.addEventListener('open', () => setOnline(true));
  es.addEventListener('env', (e) => { const env = JSON.parse(e.data); queue = queue.then(() => receive(env)).catch((x) => console.warn(x)); });
  es.addEventListener('contacts', async () => {
    const before = new Set(st.requests.map((r) => r.id));
    const pending = new Set([...st.contacts.values()].filter((c) => c.pending).map((c) => c.id));
    await loadContacts();
    const fresh = st.requests.find((r) => !before.has(r.id));
    if (fresh) { toast(t('new_request').replace('{name}', fresh.name)); notify('KOVO', t('new_request').replace('{name}', fresh.name)); }
    const accepted = [...st.contacts.values()].find((c) => pending.has(c.id) && !c.pending);
    if (accepted) toast(t('request_accepted').replace('{name}', accepted.name));
    if (st.active && st.contacts.has(st.active)) openChat(st.active);
  });
  es.addEventListener('presence', (e) => {
    const p = JSON.parse(e.data);
    const c = st.contacts.get(p.user);
    if (c) { c.online = p.online; renderList(); if (st.active === p.user) renderChatHeader(); }
  });
  es.onerror = async () => {
    setOnline(false);
    if (es.readyState === EventSource.CLOSED) {
      await sleep(1500);
      try { await ensureDevice(); } catch (e) { if (e.status === 401) return boot(); }
      connect();
    }
  };
}
function setOnline(on) {
  st.online = on;
  document.body.classList.toggle('offline', !on);   // header logo turns to dots while there is no connection
  if (on) splashConnected();
}
addEventListener('offline', () => setOnline(false));
function ack(id) {
  acks.push(id);
  clearTimeout(ackTimer);
  ackTimer = setTimeout(() => { const ids = acks.splice(0); api('/api/ack', { method: 'POST', body: { ids } }).catch(() => acks.push(...ids)); }, 250);
}

async function receive(env) {
  let payload;
  try {
    let dev = (await devicesOf(env.from)).find((d) => d.id === env.fromDevice);
    if (!dev) dev = (await devicesOf(env.from, true)).find((d) => d.id === env.fromDevice);
    if (!dev) throw new Error('unknown sender device');
    const known = await S.getPeer(env.from);
    const signPub = known?.keys?.[dev.id] || dev.sign_pub;
    payload = await K.open(env.sealed, { ecdhKey: st.device.ecdh.privateKey, fromSignPub: signPub, from: env.fromDevice, to: st.device.id });
  } catch (e) {
    console.warn('could not open envelope', e);
    if (env.kind === 'msg') await addLocal(env.from, { t: 'notice', text: t('failed_decrypt') });
    return ack(env.id);
  }
  ack(env.id);
  const fromMe = env.from === st.me.id;
  const chat = fromMe ? payload.peer : env.from;
  if (env.kind === 'msg') {
    if (await S.getMsg(payload.id)) return;
    if (!fromMe && !st.contacts.has(env.from)) await loadContacts();
    const m = { ...payload, chat, from: env.from, mine: fromMe, status: fromMe ? 'sent' : undefined };
    delete m.peer;
    await S.putMsg(m);
    await touchChat(chat, m, !fromMe && !(st.active === chat && !document.hidden));
    if (!fromMe) {
      st.typing.delete(chat);
      const seen = st.active === chat && !document.hidden;
      sendTo(env.from, 'rcpt', { t: 'rcpt', ids: [m.id], st: seen ? 'read' : 'delivered' }).catch(() => {});
      if (!seen) notify(st.contacts.get(env.from)?.name || '', preview(m));
    }
    if (st.active === chat) appendMsg(m);
  } else if (env.kind === 'rcpt') {
    for (const id of payload.ids || []) {
      const m = await S.getMsg(id);
      if (m && m.mine && rank(payload.st) > rank(m.status)) { m.status = payload.st; await S.putMsg(m); updateTicks(m); }
    }
  } else if (env.kind === 'sig') {
    await onSignal(env.from, env.fromDevice, payload);
  } else if (env.kind === 'sync' && fromMe) {
    if (payload.t === 'stop-ring' && st.incoming?.id === payload.id) dismissIncoming('answered_elsewhere');
  }
}
const rank = (s) => ({ sending: 0, sent: 1, delivered: 2, read: 3 }[s] ?? 0);

async function touchChat(id, m, unread) {
  const c = st.chats.get(id) || { id, unread: 0 };
  c.lastMsg = { t: m.t, text: m.t === 'text' ? String(m.text).slice(0, 120) : m.text, video: m.video, reason: m.reason, dur: m.dur, mine: m.mine };
  c.last = preview(m); c.ts = m.ts; c.mine = !!m.mine;
  if (unread) c.unread = (c.unread || 0) + 1;
  st.chats.set(id, c);
  await S.putChat(c);
  renderList();
}
function preview(m) {
  if (m.t === 'text') return m.text;
  if (m.t === 'image') return '📷 ' + t('photo');
  if (m.t === 'voice') return '🎤 ' + t('voice') + (m.dur ? ` ${fmtDur(m.dur)}` : '');
  if (m.t === 'call') return (m.video ? '📹 ' : '📞 ') + callLabel(m);
  return m.text || '';
}
async function addLocal(chat, data) {
  const m = { id: rid(), chat, ts: Date.now(), mine: false, local: true, ...data };
  await S.putMsg(m);
  if (m.t === 'call') await touchChat(chat, m, !m.mine && (m.reason === 'missed'));
  if (st.active === chat) appendMsg(m);
  return m;
}

// ---------------------------------------------------------------- contacts
async function loadContacts() {
  try {
    const r = await api('/api/contacts');
    st.contacts = new Map(r.contacts.map((c) => [c.id, c]));
    st.requests = r.requests;
  } catch (e) { if (e.status === 401) return boot(); }
  renderList();
}
async function addContact(q) {
  try {
    const { contact } = await api('/api/contacts', { method: 'POST', body: q });
    st.contacts.set(contact.id, contact);
    st.requests = st.requests.filter((r) => r.id !== contact.id);
    renderList();
    openChat(contact.id);
    if (contact.pending) toast(t('request_sent'));
    return true;
  } catch (e) {
    if (e.code === 'no_such_user') return false;
    toast(e.code || 'Error');
    return null;
  }
}
const inviteLink = () => `${location.origin}/?add=${st.me.number || st.me.id}&k=${st.me.invite}`;
const at = (u) => (u.username ? '@' + u.username : '');

// ---------------------------------------------------------------- main layout
window.kovoBack = () => {
  const w = $('.sheet-wrap');
  if (w) { (w.close || (() => w.remove()))(); return true; }
  if (document.body.classList.contains('in-chat')) { closeChat(); return true; }
  return false;
};

let deferredInstall;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; renderList(); });

function renderMain() {
  app().replaceChildren(
    h('div', { class: 'shell' },
      h('aside', { class: 'side' },
        h('header', { class: 'side-head' },
          h('div', { class: 'brand', 'aria-label': 'KOVO ' + appVersion() }, brandmark(true, 'head'), h('small', { class: 'ver' }, 'v' + appVersion())),
          h('button', { class: 'icon-btn', onclick: () => openQr('mine'), title: t('my_qr'), 'aria-label': t('my_qr') }, icon('qr')),
          h('button', { class: 'icon-btn', onclick: openAdd, title: t('add_contact'), 'aria-label': t('add_contact') }, icon('userplus')),
          h('button', { class: 'icon-btn', onclick: openSettings, title: t('settings'), 'aria-label': t('settings') }, icon('settings')),
          h('button', { class: 'me', onclick: openSettings, 'aria-label': t('settings') }, avatar(st.me, 34))),
        h('div', { class: 'search' }, icon('search'), h('input', { type: 'search', placeholder: t('search'), value: st.filter, oninput: (e) => { st.filter = e.target.value.toLowerCase(); renderList(); } })),
        h('div', { class: 'offline-bar' }, t('offline_banner')),
        h('div', { id: 'list', class: 'list' }),
        h('nav', { class: 'tabs', id: 'tabs' })),
      h('main', { id: 'chat', class: 'chat' }, emptyChat())));
  renderList();
  if (st.active) openChat(st.active);
}

function emptyChat() {
  return h('div', { class: 'empty' }, h('div', { class: 'empty-art' }, icon('shield')), h('h2', {}, t('empty_title')), h('p', {}, t('empty_text')),
    h('p', { class: 'e2e' }, icon('lock'), t('e2e_banner')));
}

// Bottom tabs: Chats and Calls.
function renderTabs() {
  const nav = $('#tabs');
  if (!nav) return;
  const unread = [...st.chats.values()].reduce((n, c) => n + (c.unread || 0), 0);
  const cur = st.tab || 'chats';
  const tab = (id, ic, label, badge) => h('button', { class: 'tab' + (cur === id ? ' on' : ''), 'aria-current': cur === id ? 'page' : null,
    onclick: () => { st.tab = id; $('#list').scrollTop = 0; renderList(); } }, h('span', { class: 'tab-ic' }, icon(ic), badge ? h('i', { class: 'badge' }, badge) : null), h('b', {}, label));
  nav.replaceChildren(tab('chats', 'chat', t('tab_chats'), unread), tab('calls', 'phone', t('tab_calls'), 0));
}

// The Calls tab: every call, newest first; tap the icon to call back, the row to open the chat.
async function renderCalls() {
  const list = $('#list');
  const calls = await S.callMsgs();
  if (st.tab !== 'calls') return;
  const kids = [];
  for (const m of calls) {
    const c = st.contacts.get(m.chat);
    if (!c) continue;
    if (st.filter && !c.name.toLowerCase().includes(st.filter) && !(c.username || '').includes(st.filter.replace(/^@/, ''))) continue;
    const missed = !m.mine && (m.reason === 'missed' || m.reason === 'declined');
    const when = (fmtDay(m.ts) === t('today') ? t('today') : fmtDay(m.ts)) + ', ' + fmtTime(m.ts);
    const can = !c.blocked && !c.pending;
    kids.push(h('div', { class: 'row call-row', role: 'button', tabindex: 0, onclick: () => { st.tab = 'chats'; openChat(c.id); } },
      avatar(c),
      h('div', { class: 'row-main' },
        h('b', { class: missed ? 'danger' : '' }, h('bdi', {}, c.name)),
        h('small', { class: 'call-when' }, h('span', { class: 'dir ' + (missed ? 'missed' : 'ok') }, icon(m.mine ? 'arrowout' : 'arrowin')), when,
          m.dur ? ' · ' + fmtDur(m.dur) : '')),
      can ? h('button', { class: 'qcall', title: t(m.video ? 'video_call' : 'voice_call'), 'aria-label': t(m.video ? 'video_call' : 'voice_call') + ' · ' + c.name,
        onclick: (e) => { e.stopPropagation(); startCall(c.id, !!m.video); } }, icon(m.video ? 'video' : 'phone')) : null));
  }
  if (!kids.length) kids.push(h('div', { class: 'list-empty' }, h('p', { class: 'muted' }, t('no_calls'))));
  list.replaceChildren(h('div', { class: 'sec' }, t('recent_calls')), ...kids);
}

function renderList() {
  const list = $('#list');
  if (!list) return;
  renderTabs();
  if (st.tab === 'calls') { renderCalls(); return; }
  const items = [...st.contacts.values()].map((c) => ({ c, chat: st.chats.get(c.id) || { ts: 0 } }))
    .filter(({ c }) => !st.filter || c.name.toLowerCase().includes(st.filter) || (c.email || '').includes(st.filter) || (c.username || '').includes(st.filter.replace(/^@/, '')))
    .sort((a, b) => (b.chat.ts || 0) - (a.chat.ts || 0) || a.c.name.localeCompare(b.c.name));
  const kids = [];
  // Android phone in a browser: offer the KOVO app (it rings even when closed).
  if (st.androidApk && /Android/i.test(navigator.userAgent) && !window.KovoAndroid) {
    kids.push(h('a', { class: 'install', href: '/download/kovo.apk', download: 'KOVO.apk' },
      icon('download'), h('span', {}, h('b', {}, t('get_android')), h('small', {}, t('get_android_text')))));
  } else if (deferredInstall && !window.KovoAndroid) {
    kids.push(h('button', { class: 'install', onclick: async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; renderList(); } },
      icon('download'), h('span', {}, h('b', {}, t('install')), h('small', {}, t('install_text')))));
  }
  if (st.requests.length) {
    kids.push(h('div', { class: 'sec' }, t('requests')));
    for (const r of st.requests) {
      kids.push(h('div', { class: 'row req' }, avatar(r), h('div', { class: 'row-main' }, h('b', {}, r.name), h('small', {}, at(r))),
        h('button', { class: 'btn sm primary', onclick: () => addContact({ id: r.id }) }, t('accept')),
        h('button', { class: 'btn sm ghost', onclick: async () => { await api('/api/contacts/decline', { method: 'POST', body: { id: r.id } }); loadContacts(); } }, t('decline')),
        h('button', { class: 'icon-btn', title: t('block'), 'aria-label': t('block'), onclick: async () => { await api('/api/contacts/block', { method: 'POST', body: { id: r.id } }); loadContacts(); } }, icon('ban'))));
    }
  }
  for (const { c, chat } of items) {
    const typing = st.typing.get(c.id) > Date.now();
    // Quick call: voice and video right in the list (only with accepted contacts).
    const quick = (video) => h('button', { class: 'qcall', title: t(video ? 'video_call' : 'voice_call'), 'aria-label': t(video ? 'video_call' : 'voice_call') + ' · ' + c.name,
      onclick: (e) => { e.stopPropagation(); startCall(c.id, video); } }, icon(video ? 'video' : 'phone'));
    const calls = c.blocked || c.pending ? null : h('div', { class: 'row-calls' }, quick(false), quick(true));
    kids.push(h('div', { class: 'row' + (st.active === c.id ? ' on' : ''), role: 'button', tabindex: 0, onclick: () => openChat(c.id),
      onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); openChat(c.id); } } },
      avatar(c),
      h('div', { class: 'row-main' },
        h('div', { class: 'row-top' }, h('b', {}, c.name), chat.ts ? h('small', { class: chat.unread ? 'accent' : '' }, fmtDay(chat.ts) === t('today') ? fmtTime(chat.ts) : fmtDay(chat.ts)) : null),
        h('div', { class: 'row-bot' }, h('span', { class: typing ? 'accent' : '', dir: 'auto' }, typing ? t('typing') : c.blocked ? '⛔ ' + t('block') : c.pending ? '⏳ ' + t('request_sent') : (chat.lastMsg ? preview(chat.lastMsg) : chat.last) || c.about || at(c) || ''),
          chat.unread ? h('i', { class: 'badge' }, chat.unread) : null)), calls));
  }
  if (!items.length && !st.requests.length) kids.push(h('div', { class: 'list-empty' }, h('button', { class: 'btn primary', onclick: openAdd }, icon('userplus'), t('add_contact'))));
  list.replaceChildren(...kids);
  const unread = [...st.chats.values()].reduce((n, c) => n + (c.unread || 0), 0);
  document.title = unread ? `(${unread}) KOVO` : 'KOVO';
  navigator.setAppBadge?.(unread || undefined)?.catch?.(() => {});
}

// ---------------------------------------------------------------- a conversation
async function openChat(id) {
  st.active = id;
  const c = st.contacts.get(id);
  if (!c) return;
  document.body.classList.add('in-chat');
  const chat = st.chats.get(id);
  if (chat?.unread) { chat.unread = 0; await S.putChat(chat); }
  const box = $('#chat');
  box.replaceChildren(
    h('header', { class: 'chat-head', id: 'chat-head' }),
    h('div', { class: 'msgs', id: 'msgs' }),
    composer(c));
  renderChatHeader();
  renderList();
  const msgs = await S.chatMsgs(id);
  if (st.active !== id) return;
  const list = $('#msgs');
  list.replaceChildren(h('div', { class: 'e2e-pill' }, icon('lock'), t('e2e_banner')));
  lastDay = '';
  for (const m of msgs) appendMsg(m, false);
  list.scrollTop = list.scrollHeight;
  // Mark what they sent as read.
  const unreadIds = msgs.filter((m) => !m.mine && !m.local && !m.readSent).map((m) => m.id);
  if (unreadIds.length) {
    sendTo(id, 'rcpt', { t: 'rcpt', ids: unreadIds.slice(-100), st: 'read' }).catch(() => {});
    for (const m of msgs) if (unreadIds.includes(m.id)) { m.readSent = 1; S.putMsg(m); }
  }
  if (matchMedia('(min-width: 800px)').matches) $('#composer-input')?.focus();
}

function renderChatHeader() {
  const c = st.contacts.get(st.active), head = $('#chat-head');
  if (!c || !head) return;
  const typing = st.typing.get(c.id) > Date.now();
  head.replaceChildren(
    h('button', { class: 'icon-btn back', onclick: closeChat, 'aria-label': 'Back' }, icon('back')),
    avatar(c, 40),
    h('div', { class: 'who' }, h('b', {}, c.name), h('small', { class: typing || c.online ? 'accent' : '', dir: 'auto' }, c.pending ? at(c) : typing ? t('typing') : c.online ? t('online') : t('offline'))),
    h('button', { class: 'icon-btn', title: t('voice_call'), 'aria-label': t('voice_call'), disabled: c.blocked || c.pending, onclick: () => startCall(c.id, false) }, icon('phone')),
    h('button', { class: 'icon-btn', title: t('video_call'), 'aria-label': t('video_call'), disabled: c.blocked || c.pending, onclick: () => startCall(c.id, true) }, icon('video')),
    h('button', { class: 'icon-btn', 'aria-label': 'More', onclick: (e) => chatMenu(c, e.currentTarget) }, icon('more')));
}

function closeChat() {
  st.active = null;
  document.body.classList.remove('in-chat');
  $('#chat').replaceChildren(emptyChat());
  renderList();
}

let lastDay = '';
function appendMsg(m, scroll = true) {
  const list = $('#msgs');
  if (!list) return;
  if (list.querySelector(`[data-id="${CSS.escape(m.id)}"]`)) return;
  const day = fmtDay(m.ts);
  if (day !== lastDay) { list.append(h('div', { class: 'day' }, h('span', {}, day))); lastDay = day; }
  const near = list.scrollHeight - list.scrollTop - list.clientHeight < 160;
  list.append(bubble(m));
  if (scroll && (near || m.mine)) list.scrollTop = list.scrollHeight;
}

function ticks(m) {
  if (!m.mine || m.local) return null;
  const s = m.status || 'sent';
  return h('span', { class: 'tick ' + s, title: t(s === 'sent' ? 'sending' : s) }, icon(s === 'sending' ? 'clock' : s === 'sent' ? 'check' : 'check2'));
}
function updateTicks(m) {
  const el = document.querySelector(`[data-id="${CSS.escape(m.id)}"] .tick`);
  if (el) el.replaceWith(ticks(m));
}

function callLabel(m) {
  const key = m.reason === 'missed' ? 'call_missed' : m.reason === 'declined' ? 'call_declined' : m.reason === 'busy' ? 'call_busy'
    : m.reason === 'failed' ? 'call_failed' : m.reason === 'no_answer' ? 'no_answer' : `call_${m.video ? 'video' : 'voice'}_${m.mine ? 'out' : 'in'}`;
  return t(key) + (m.dur ? ` · ${fmtDur(m.dur)}` : '');
}

function bubble(m) {
  if (m.t === 'notice') return h('div', { class: 'notice', 'data-id': m.id }, icon('shield'), m.text);
  if (m.t === 'call') {
    return h('div', { class: 'callrow' + (m.reason === 'missed' ? ' missed' : ''), 'data-id': m.id },
      icon(m.video ? 'video' : 'phone'), callLabel(m), h('small', {}, fmtTime(m.ts)));
  }
  const body = [];
  if (m.t === 'image') body.push(imageEl(m));
  if (m.t === 'voice') body.push(voiceEl(m));
  if (m.text) body.push(h('div', { class: 'text', dir: 'auto' }, linkify(m.text)));
  return h('div', { class: 'msg ' + (m.mine ? 'out' : 'in') + (m.t === 'image' ? ' media' : ''), 'data-id': m.id },
    h('div', { class: 'bub' }, body, h('span', { class: 'meta' }, fmtTime(m.ts), ticks(m))));
}

function linkify(text) {
  const out = [];
  let last = 0;
  for (const mm of text.matchAll(/https?:\/\/[^\s<]+/g)) {
    out.push(text.slice(last, mm.index));
    out.push(h('a', { href: mm[0], target: '_blank', rel: 'noopener noreferrer nofollow' }, mm[0]));
    last = mm.index + mm[0].length;
  }
  out.push(text.slice(last));
  return out;
}

const blobUrls = new Map();
async function blobUrl(b) {
  if (blobUrls.has(b.id)) return blobUrls.get(b.id);
  const cached = await S.kvGet('blob:' + b.id);
  let bytes = cached;
  if (!bytes) {
    const r = await fetch('/api/blobs/' + b.id, { credentials: 'same-origin' });
    if (!r.ok) throw new Error('gone');
    bytes = await K.decryptFile(await r.arrayBuffer(), b.key);
    S.kvSet('blob:' + b.id, bytes).catch(() => {});
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: b.mime }));
  blobUrls.set(b.id, url);
  return url;
}

function imageEl(m) {
  const ratio = m.blob?.w && m.blob?.h ? `${m.blob.w}/${m.blob.h}` : '4/3';
  const img = h('img', { alt: '', style: `aspect-ratio:${ratio}`, src: m.thumb || '' , class: 'blur' });
  blobUrl(m.blob).then((u) => { img.src = u; img.classList.remove('blur'); }).catch(() => img.classList.add('gone'));
  img.onclick = () => { if (!img.classList.contains('blur')) viewer(img.src); };
  return img;
}
function viewer(src) {
  const v = h('div', { class: 'viewer', onclick: () => v.remove() }, h('img', { src, alt: '' }), h('button', { class: 'icon-btn close' }, icon('x')));
  document.body.append(v);
}

function voiceEl(m) {
  const btn = h('button', { class: 'play' }, icon('play'));
  const bar = h('div', { class: 'wave' }, h('i'));
  const dur = h('small', {}, fmtDur(m.dur || 0));
  let audio;
  btn.onclick = async () => {
    if (!audio) {
      audio = new Audio(await blobUrl(m.blob));
      audio.ontimeupdate = () => { bar.firstChild.style.width = `${(audio.currentTime / (audio.duration || m.dur || 1)) * 100}%`; dur.textContent = fmtDur(Math.floor(audio.currentTime)); };
      audio.onended = () => { btn.replaceChildren(icon('play')); bar.firstChild.style.width = '0'; dur.textContent = fmtDur(m.dur || 0); };
    }
    if (audio.paused) { audio.play(); btn.replaceChildren(icon('pause')); } else { audio.pause(); btn.replaceChildren(icon('play')); }
  };
  return h('div', { class: 'voice' }, btn, bar, dur);
}

// ---------------------------------------------------------------- writing
function composer(c) {
  if (c.pending) {
    return h('footer', { class: 'composer waiting' }, icon('clock'), h('span', {}, t('pending_text').replace('{name}', c.name)),
      h('button', { class: 'btn sm ghost', onclick: async () => { await api('/api/contacts/' + c.id, { method: 'DELETE' }); closeChat(); loadContacts(); } }, t('cancel_request')));
  }
  const input = h('textarea', { id: 'composer-input', rows: 1, placeholder: t('type_message'), dir: 'auto', disabled: c.blocked, 'aria-label': t('type_message') });
  const sendBtn = h('button', { class: 'send', 'aria-label': t('send') }, icon('mic'));
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) sendImage(c.id, f); } });
  let typingSent = 0;
  const fit = () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; };
  input.oninput = () => {
    fit();
    sendBtn.replaceChildren(icon(input.value.trim() ? 'send' : 'mic'));
    if (input.value && Date.now() - typingSent > 3000) { typingSent = Date.now(); sendTo(c.id, 'sig', { t: 'typing' }).catch(() => {}); }
  };
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer: fine)').matches) { e.preventDefault(); go(); } };
  const go = () => {
    const text = input.value.trim();
    if (!text) return recordVoice(c.id, sendBtn);
    input.value = ''; fit(); sendBtn.replaceChildren(icon('mic'));
    sendMessage(c.id, { t: 'text', text: text.slice(0, 8000) });
  };
  sendBtn.onclick = go;
  return h('footer', { class: 'composer' },
    h('button', { class: 'icon-btn', 'aria-label': t('photo'), disabled: c.blocked, onclick: () => file.click() }, icon('image')), file,
    h('div', { class: 'field' }, input), sendBtn);
}

async function sendMessage(peer, data) {
  const m = { id: rid(), ts: Date.now(), ...data };
  const local = { ...m, chat: peer, from: st.me.id, mine: true, status: 'sending' };
  await S.putMsg(local);
  appendMsg(local);
  await touchChat(peer, local, false);
  try {
    await sendTo(peer, 'msg', m);
    local.status = 'sent';
  } catch (e) {
    toast(e.code === 'not_allowed' ? t('block') : t('offline_banner'));
    local.status = 'sending';
    retryLater(peer, m);
  }
  const cur = await S.getMsg(local.id);
  if (cur && rank(cur.status) < rank(local.status)) { cur.status = local.status; await S.putMsg(cur); updateTicks(cur); }
}
function retryLater(peer, m) {
  setTimeout(async () => {
    try { await sendTo(peer, 'msg', m); const cur = await S.getMsg(m.id); if (cur && cur.status === 'sending') { cur.status = 'sent'; await S.putMsg(cur); updateTicks(cur); } }
    catch { retryLater(peer, m); }
  }, 5000);
}

async function upload(bytes) {
  const { data, key } = await K.encryptFile(bytes);
  const { id } = await api('/api/blobs', { method: 'POST', body: data, raw: true });
  return { id, key };
}

/** Photos are re-encoded on the device (max 1600 px, WebP) before encryption: typically 5–15× smaller. */
async function sendImage(peer, file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), hh = Math.round(bmp.height * scale);
    const cv = Object.assign(document.createElement('canvas'), { width: w, height: hh });
    cv.getContext('2d').drawImage(bmp, 0, 0, w, hh);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/webp', 0.8));
    const mime = blob?.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const out = blob?.type === 'image/webp' ? blob : await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.82));
    const tc = Object.assign(document.createElement('canvas'), { width: 24, height: Math.max(1, Math.round(24 * hh / w)) });
    tc.getContext('2d').drawImage(bmp, 0, 0, tc.width, tc.height);
    const thumb = tc.toDataURL('image/webp', 0.5);
    const bytes = new Uint8Array(await out.arrayBuffer());
    const ref = await upload(bytes);
    const b = { ...ref, mime, w, h: hh, size: bytes.length };
    await S.kvSet('blob:' + ref.id, bytes);
    sendMessage(peer, { t: 'image', blob: b, thumb });
  } catch (e) { console.warn(e); toast('Photo could not be sent'); }
}

/** Voice notes: Opus at 24 kb/s ≈ 180 KB per minute. */
async function recordVoice(peer, btn) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return;
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
  catch { return toast(t('mic_denied')); }
  const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((x) => MediaRecorder.isTypeSupported(x)) || '';
  const rec = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 24000 });
  const chunks = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  const started = Date.now();
  const bar = h('div', { class: 'recbar' }, h('i', { class: 'recdot' }), h('span', {}, t('recording')), h('b', {}, '0:00'),
    h('button', { class: 'btn sm ghost', onclick: () => { cancelled = true; rec.stop(); } }, t('cancel')));
  let cancelled = false;
  const tick = setInterval(() => { bar.querySelector('b').textContent = fmtDur(Math.floor((Date.now() - started) / 1000)); if (Date.now() - started > 300_000) rec.stop(); }, 500);
  const comp = btn.closest('.composer');
  comp.classList.add('recording'); comp.prepend(bar);
  btn.replaceChildren(icon('send'));
  const prev = btn.onclick;
  btn.onclick = () => rec.stop();
  rec.onstop = async () => {
    clearInterval(tick); stream.getTracks().forEach((x) => x.stop());
    bar.remove(); comp.classList.remove('recording'); btn.onclick = prev; btn.replaceChildren(icon('mic'));
    const dur = Math.round((Date.now() - started) / 1000);
    if (cancelled || dur < 1) return;
    const blob = new Blob(chunks, { type: rec.mimeType || type });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    try {
      const ref = await upload(bytes);
      await S.kvSet('blob:' + ref.id, bytes);
      sendMessage(peer, { t: 'voice', blob: { ...ref, mime: blob.type, size: bytes.length }, dur });
    } catch { toast(t('offline_banner')); }
  };
  rec.start(1000);
}

// ---------------------------------------------------------------- sheets (menus and dialogs)
function sheet(title, ...content) {
  const close = () => { wrap.classList.add('out'); setTimeout(() => wrap.remove(), 180); };
  const wrap = h('div', { class: 'sheet-wrap', onclick: (e) => { if (e.target === wrap) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('header', {}, h('h3', {}, title), h('button', { class: 'icon-btn', onclick: () => close(), 'aria-label': 'Close' }, icon('x'))),
      h('div', { class: 'sheet-body' }, content)));
  document.body.append(wrap);
  wrap.close = close;
  return wrap;
}

// New contact: one search box over everyone on KOVO (name, @username, a KOVO number or an e-mail).
function openAdd() {
  const input = h('input', { type: 'search', placeholder: t('find_ph'), autocomplete: 'off', autocapitalize: 'none', spellcheck: false, enterkeyhint: 'search' });
  const results = h('div', { class: 'found' });
  let timer, seq = 0;
  const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(v);
  const act = (u) => {
    if (u.status === 'contact') return h('button', { class: 'btn sm ghost', onclick: () => { w.close(); openChat(u.id); } }, t('open_chat'));
    if (u.status === 'sent') return h('span', { class: 'muted small nowrap' }, t('request_sent'));
    return h('button', { class: 'btn sm primary', onclick: async (e) => {
      e.currentTarget.disabled = true;
      if (await addContact({ id: u.id })) w.close();
    } }, u.status === 'received' ? t('accept') : t('add'));
  };
  const row = (u) => h('div', { class: 'row' }, avatar(u, 40),
    h('div', { class: 'row-main' }, h('b', {}, u.name || u.username), h('small', { dir: 'ltr' }, u.number || '@' + u.username)), act(u));
  const find = async (offset = 0) => {
    const v = input.value.trim(), my = ++seq;
    if (isEmail(v)) {
      results.replaceChildren(h('button', { class: 'row', onclick: async () => {
        const ok = await addContact({ email: v });
        if (ok) return w.close();
        if (ok === false) results.replaceChildren(h('p', { class: 'muted small hint' }, t('no_user')));
      } }, icon('mail'), h('div', { class: 'row-main' }, h('b', {}, v), h('small', {}, t('send_request')))));
      return;
    }
    let r = { users: [], more: false };
    try { r = await api(`/api/users/search?q=${encodeURIComponent(v)}&offset=${offset}`); } catch { /* offline */ }
    if (my !== seq) return;
    results.querySelector('.more')?.remove();
    const rows = r.users.map(row);
    if (r.more) rows.push(h('button', { class: 'btn ghost sm more', onclick: () => find(offset + r.users.length) }, t('show_more')));
    if (offset) results.append(...rows);
    else results.replaceChildren(...(rows.length ? rows : [h('p', { class: 'muted small hint' }, v ? t('no_results') : t('nobody_yet'))]));
  };
  input.oninput = () => { clearTimeout(timer); timer = setTimeout(() => find(), 250); };
  const w = sheet(t('add_contact'),
    h('form', { class: 'add', onsubmit: (e) => { e.preventDefault(); clearTimeout(timer); find(); input.blur(); } }, icon('search'), input),
    results);
  w.querySelector('.sheet')?.classList.add('tall');
  find();
  if (matchMedia('(min-width: 800px)').matches) setTimeout(() => input.focus(), 50);
}

// The QR window (header QR button): my code with my KOVO number, or scan someone else's.
function openQr(tab = 'mine') {
  const body = h('div', { class: 'qr-body' });
  const tabs = h('div', { class: 'seg' });
  let stopScan = () => {};
  const show = (which) => {
    stopScan(); stopScan = () => {};
    tabs.replaceChildren(
      h('button', { class: which === 'mine' ? 'on' : '', onclick: () => show('mine') }, icon('qr'), t('my_qr')),
      h('button', { class: which === 'scan' ? 'on' : '', onclick: () => show('scan') }, icon('scan'), t('scan_qr')));
    if (which === 'mine') body.replaceChildren(...myCode());
    else { const s = scanner(w); body.replaceChildren(...s.nodes); stopScan = s.stop; }
  };
  const w = sheet(t('kovo_number'), tabs, body);
  new MutationObserver((_, o) => { if (!w.isConnected) { stopScan(); o.disconnect(); } }).observe(document.body, { childList: true });
  show(tab);
}

function myCode() {
  const link = inviteLink(), num = st.me.number || '';
  const img = h('img', { class: 'qr', alt: num, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qrSvg(link)) });
  return [
    h('div', { class: 'qr-card' }, img, h('b', { class: 'num', dir: 'ltr' }, num), h('small', {}, st.me.name, ' · ', h('span', { dir: 'ltr' }, at(st.me)))),
    h('div', { class: 'qr-btns' },
      h('button', { class: 'btn ghost', onclick: async () => { try { await navigator.clipboard.writeText(num); toast(t('copied')); } catch { /* blocked */ } } }, icon('copy'), t('copy_number')),
      shareBtn(link)),
    h('p', { class: 'muted small center' }, t('qr_hint')),
  ];
}

// Camera scan where the browser reads QR codes (Chrome on Android, the KOVO app); a number can always be typed.
function scanner(w) {
  const status = h('p', { class: 'muted small center' }, t('scan_hint'));
  const video = h('video', { class: 'scan-video', playsinline: true, muted: true, autoplay: true });
  const box = h('div', { class: 'scan-box' }, video, h('i', { class: 'scan-frame' }));
  const numIn = h('input', { placeholder: 'KOVO-213-ABC123', inputmode: 'text', autocapitalize: 'characters', autocomplete: 'off', spellcheck: false, dir: 'ltr' });
  const byNumber = h('form', { class: 'add', onsubmit: async (e) => {
    e.preventDefault();
    const v = numIn.value.trim();
    if (!v) return;
    const ok = await addContact({ number: v });
    if (ok) w.close();
    else if (ok === false) toast(t('no_number'));
  } }, numIn, h('button', { class: 'btn primary' }, t('add')));
  let stream, done = false;
  const stop = () => { done = true; stream?.getTracks().forEach((tr) => tr.stop()); };
  const nodes = [box, status, h('div', { class: 'sec' }, t('enter_number')), byNumber];
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
    box.remove(); nodes.shift(); status.textContent = t('scan_unsupported');
    return { nodes, stop };
  }
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (done) return stop();
      video.srcObject = stream; await video.play();
    } catch { status.textContent = t('scan_no_camera'); return; }
    const det = new BarcodeDetector({ formats: ['qr_code'] });
    while (!done) {
      await sleep(250);
      let codes = [];
      try { codes = await det.detect(video); } catch { /* frame not ready */ }
      for (const c of codes) {
        let u;
        try { u = new URL(c.rawValue); } catch { continue; }
        const id = u.searchParams.get('add');
        if (u.origin !== location.origin || !id) { status.textContent = t('scan_not_kovo'); continue; }
        stop(); w.close();
        if (id === st.me.id || id === st.me.number) return toast(t('scan_self'));
        await addContact({ id, invite: u.searchParams.get('k') || undefined });
        return;
      }
    }
  })();
  return { nodes, stop };
}

function shareBtn(link) {
  return h('button', { class: 'btn ghost', onclick: async () => {
    const text = t('invite_text') + link;
    if (navigator.share) { try { await navigator.share({ title: 'KOVO', text, url: link }); } catch { /* closed */ } }
    else { await navigator.clipboard.writeText(text); toast('✓'); }
  } }, icon('share'), t('invite'));
}

function chatMenu(c) {
  const w = sheet(c.name,
    h('div', { class: 'profile' }, avatar(c, 72), h('b', {}, c.name), h('small', { dir: 'ltr' }, [at(c), c.number, c.email].filter(Boolean).join(' · ')), c.about ? h('p', {}, c.about) : null),
    h('button', { class: 'menu-item', onclick: () => { w.close(); showSafety(c); } }, icon('shield'), t('safety')),
    h('button', { class: 'menu-item', onclick: async () => { w.close(); await api('/api/contacts/block', { method: 'POST', body: { id: c.id, blocked: !c.blocked } }); await loadContacts(); openChat(c.id); } }, icon('ban'), c.blocked ? t('unblock') : t('block')),
    h('button', { class: 'menu-item danger', onclick: () => { w.close(); reportUser(c); } }, icon('flag'), t('report')),
    h('button', { class: 'menu-item danger', onclick: async () => { w.close(); await api('/api/contacts/' + c.id, { method: 'DELETE' }); closeChat(); loadContacts(); } }, icon('trash'), t('remove')));
}

async function showSafety(c) {
  const mine = (await devicesOf(st.me.id, true)).map((d) => d.sign_pub);
  const theirs = (await devicesOf(c.id, true)).map((d) => d.sign_pub);
  const code = await K.safetyCode(mine, theirs);
  sheet(t('safety'), h('p', { class: 'muted' }, t('safety_text')), h('div', { class: 'safety' }, code.map((g) => h('span', {}, g))));
}

async function reportUser(c) {
  const reason = h('select', {}, ['spam', 'abuse', 'illegal', 'fraud', 'other'].map((r) => h('option', { value: r }, t('r_' + r))));
  const include = h('input', { type: 'checkbox', checked: true });
  const w = sheet(t('report_title'),
    h('label', { class: 'field-l' }, t('report_reason'), reason),
    h('label', { class: 'check' }, include, t('report_include')),
    h('button', { class: 'btn primary danger-bg', onclick: async () => {
      let evidence = '';
      if (include.checked) {
        const msgs = (await S.chatMsgs(c.id, 30)).filter((m) => m.t === 'text' || m.t === 'image' || m.t === 'voice');
        evidence = msgs.map((m) => `[${new Date(m.ts).toISOString()}] ${m.mine ? st.me.email : c.email}: ${m.t === 'text' ? m.text : '<' + m.t + '>'}`).join('\n');
      }
      await api('/api/reports', { method: 'POST', body: { user: c.id, reason: reason.value, evidence } });
      w.close(); toast(t('reported'));
    } }, t('report_send')));
}

async function openSettings() {
  const name = h('input', { value: st.me.name, maxlength: 60 });
  const about = h('input', { value: st.me.about || '', maxlength: 140 });
  const uname = h('input', { value: st.me.username || '', maxlength: 20, autocapitalize: 'none', spellcheck: false, dir: 'ltr' });
  const unameMsg = h('small', { class: 'muted' }, t('username_hint'));
  const devs = h('div', { class: 'devs' });
  const w = sheet(t('settings'),
    h('div', { class: 'profile' }, avatar(st.me, 72), h('b', { class: 'num', dir: 'ltr' }, st.me.number || ''), h('small', {}, st.me.email)),
    h('label', { class: 'field-l' }, t('name'), name),
    h('label', { class: 'field-l' }, t('about'), about),
    h('label', { class: 'field-l' }, t('username'), h('div', { class: 'at-field' }, h('span', {}, '@'), uname), unameMsg),
    h('button', { class: 'btn primary', onclick: async () => {
      const want = uname.value.trim().replace(/^@+/, '').toLowerCase();
      if (want !== st.me.username) {
        try { st.me.username = (await api('/api/me/username', { method: 'POST', body: { username: want } })).username; }
        catch (e) { unameMsg.textContent = t(e.code === 'username_taken' ? 'username_taken' : e.code === 'username_bad' ? 'username_bad' : 'email_fail'); unameMsg.className = 'danger'; uname.focus(); return; }
      }
      const r = await api('/api/me', { method: 'PATCH', body: { name: name.value, about: about.value } }); st.me = r.user; toast(t('saved')); renderMain();
    } }, t('save')),
    h('div', { class: 'sec' }, t('language')), langPicker(),
    h('div', { class: 'sec' }, t('appearance')), themePicker(),
    h('div', { class: 'sec' }, t('ringtone')), ringPicker(),
    h('div', { class: 'sec' }, t('video_sec')), sharpenToggle(),
    'Notification' in window && Notification.permission === 'default' ? h('button', { class: 'menu-item', onclick: (e) => { Notification.requestPermission(); e.currentTarget.remove(); } }, icon('bell'), 'Notifications') : null,
    h('div', { class: 'sec' }, t('devices')), devs,
    h('button', { class: 'menu-item', onclick: () => { w.close(); openQr('mine'); } }, icon('qr'), t('my_qr')),
    st.me.is_super ? h('a', { class: 'menu-item', href: '/admin' }, icon('shield'), t('admin')) : null,
    h('button', { class: 'menu-item', onclick: async () => { try { const tok = window.KovoAndroid?.pushToken(); if (tok) await api('/api/push', { method: 'DELETE', body: { token: tok } }); } catch { /* ignore */ } await api('/api/logout', { method: 'POST' }); await S.wipe(); location.href = '/'; } }, icon('out'), t('sign_out')),
    st.me.is_super ? null : h('button', { class: 'menu-item danger', onclick: async () => {
      if (!confirm(t('delete_confirm'))) return;
      await api('/api/me', { method: 'DELETE' }); await S.wipe(); location.href = '/';
    } }, icon('trash'), t('delete_account')),
    h('p', { class: 'legal' }, h('a', { href: '/terms', target: '_blank' }, t('terms_read')), ' · KOVO ' + appVersion() + (apkVersion() ? ' · ' + t('android_app') + ' ' + apkVersion() : '')));
  void w;
  const { devices } = await api('/api/devices');
  devs.replaceChildren(...devices.map((d) => h('div', { class: 'dev' }, h('b', {}, d.label), d.id === st.device.id ? h('small', { class: 'accent' }, t('this_device')) : h('small', {}, fmtDay(d.last_seen)),
    d.id === st.device.id ? null : h('button', { class: 'icon-btn', onclick: async (e) => { await api('/api/devices/' + d.id, { method: 'DELETE' }); e.currentTarget.parentElement.remove(); } }, icon('x')))));
}

function notify(title, body) {
  beep();
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  navigator.serviceWorker?.ready.then((r) => r.showNotification(title || 'KOVO', { body, icon: '/static/icon-192.png', tag: 'kovo-msg', renotify: true })).catch(() => {});
}

// ---------------------------------------------------------------- sounds (made on the device, nothing downloaded)
let ac;
const audioCtx = () => (ac ||= new (window.AudioContext || window.webkitAudioContext)());
function tone(freqs, dur, gain = 0.08, at = 0, type = 'sine') {
  const c = audioCtx(), t0 = c.currentTime + at;
  for (const f of freqs) {
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(c.destination); o.start(t0); o.stop(t0 + dur + 0.05);
  }
}
function beep() { try { if (!document.hidden && st.active) return; tone([880], 0.12, 0.05); tone([1320], 0.18, 0.04, 0.1); } catch { /* no audio */ } }
// Ringtones: sound files made by scripts/make-ringtones.py (the Android app has the same ones).
const RINGS = ['kovo', 'zorna', 'majd'];
const ringPref = () => { try { const v = localStorage.getItem('kovo-ring'); return RINGS.includes(v) ? v : 'kovo'; } catch { return 'kovo'; } };
const ringBufs = {};
async function ringBuffer(id) {
  if (!ringBufs[id]) ringBufs[id] = fetch('/static/ring-' + id + '.wav').then((r) => r.arrayBuffer()).then((b) => audioCtx().decodeAudioData(b));
  try { return await ringBufs[id]; } catch (e) { delete ringBufs[id]; throw e; }
}
let ringSrc = null, ringTimer, ringToken = 0;
function stopSound() { try { ringSrc?.stop(); } catch { /* already stopped */ } ringSrc = null; }
// Play a ringtone once (loop = false) or until stopRing().
async function playRing(id, loop) {
  const my = ++ringToken;
  stopSound();
  const c = audioCtx();
  if (c.state === 'suspended') c.resume().catch(() => {});
  const buf = await ringBuffer(id);
  if (my !== ringToken) return;
  const src = c.createBufferSource();
  src.buffer = buf; src.loop = !!loop;
  src.connect(c.destination); src.start();
  ringSrc = src;
}
function ring(kind) {
  stopRing();
  if (kind === 'in') {
    playRing(ringPref(), true).catch(() => {});
    navigator.vibrate?.([400, 300, 400, 300]);
    ringTimer = setInterval(() => navigator.vibrate?.([400, 300, 400, 300]), 4200);
  } else {
    const play = () => { try { tone([425], 1.0, 0.05); } catch { /* no audio */ } };
    play();
    ringTimer = setInterval(play, 4000);
  }
}
function stopRing() { clearInterval(ringTimer); ringToken++; stopSound(); navigator.vibrate?.(0); }

// ---------------------------------------------------------------- calls
async function iceServers() {
  if (!st.ice || Date.now() - st.ice.at > 3600_000) st.ice = { at: Date.now(), list: (await api('/api/config')).iceServers };
  return st.ice.list;
}

// Tells the server only "a call starts/ends" so it can ring the other person's KOVO Android app.
const ringHint = (p) => (p.t === 'offer' ? { t: 'call', id: p.id, video: !!p.video } : p.t === 'end' ? { t: 'end', id: p.id } : undefined);

async function startCall(peer, video) {
  if (st.call || st.incoming) return;
  const c = st.contacts.get(peer);
  const call = new Call({
    id: rid(), peerId: peer, video, iceServers: await iceServers(),
    signal: (p, dev) => sendTo(peer, 'sig', p, { only: dev, ring: ringHint(p) }).catch(() => {}),
  });
  st.call = call;
  callScreen(c, call, true);
  try { await call.start(); } catch (e) { console.warn(e); toast(t(video ? 'cam_denied' : 'mic_denied')); call.finish('failed', false); }
}

async function onSignal(from, fromDevice, p) {
  const c = st.contacts.get(from);
  if (p.t === 'typing') {
    st.typing.set(from, Date.now() + 4000);
    renderList(); if (st.active === from) renderChatHeader();
    setTimeout(() => { renderList(); if (st.active === from) renderChatHeader(); }, 4100);
    return;
  }
  if (p.t === 'offer') {
    if (st.call || st.incoming || !c || c.blocked) {
      if (st.incoming?.id !== p.id) sendTo(from, 'sig', { t: 'end', id: p.id, reason: 'busy' }, { only: fromDevice }).catch(() => {});
      return;
    }
    st.incoming = { id: p.id, from, fromDevice, sdp: p.sdp, video: !!p.video, at: Date.now() };
    st.incoming.timer = setTimeout(() => dismissIncoming('missed'), 45_000);
    incomingScreen(c, st.incoming);
    if (st.autoAnswer?.id === p.id && Date.now() < st.autoAnswer.until) { st.autoAnswer = null; answer(c, st.incoming); return; }
    notifyCall(c, p.video);
    return;
  }
  if (p.t === 'answer' && st.call?.id === p.id) {
    const won = await st.call.onAnswer(p.sdp, fromDevice);
    // The callee's other devices stop ringing.
    if (won) sendTo(from, 'sig', { t: 'end', id: p.id, reason: 'answered_elsewhere' }, { exclude: fromDevice }).catch(() => {});
    return;
  }
  if (p.t === 'end') {
    if (st.incoming?.id === p.id) return dismissIncoming(p.reason === 'answered_elsewhere' ? 'answered_elsewhere' : 'missed');
    if (st.call?.id === p.id && (!st.call.remoteDevice || st.call.remoteDevice === fromDevice)) {
      st.call.finish(p.reason === 'busy' ? 'busy' : p.reason === 'declined' ? 'declined' : 'ended', false);
    }
  }
}

function notifyCall(c, video) {
  ring('in');
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  navigator.serviceWorker?.ready.then((r) => r.showNotification(c.name, { body: t(video ? 'incoming_video' : 'incoming_voice'), tag: 'kovo-call', requireInteraction: true, icon: '/static/icon-192.png' })).catch(() => {});
}

async function dismissIncoming(reason) {
  const inc = st.incoming;
  if (!inc) return;
  clearTimeout(inc.timer);
  st.incoming = null;
  stopRing();
  $('.call')?.remove();
  if (reason !== 'answered_elsewhere') await addLocal(inc.from, { t: 'call', video: inc.video, mine: false, reason: reason === 'declined' ? 'declined' : 'missed' });
}

function incomingScreen(c, inc) {
  $('.call')?.remove();
  const el = h('div', { class: 'call incoming' },
    h('div', { class: 'call-bg' }),
    h('div', { class: 'call-top' }, h('small', {}, icon('lock'), 'KOVO'), avatar(c, 112), h('h2', {}, c.name), h('p', { class: 'pulse' }, t(inc.video ? 'incoming_video' : 'incoming_voice'))),
    h('div', { class: 'call-actions two' },
      h('button', { class: 'round red', onclick: async () => {
        sendTo(inc.from, 'sig', { t: 'end', id: inc.id, reason: 'declined' }, { only: inc.fromDevice }).catch(() => {});
        sendTo(st.me.id, 'sync', { t: 'stop-ring', id: inc.id }).catch(() => {});
        dismissIncoming('declined');
      } }, icon('hangup'), h('span', {}, t('decline'))),
      h('button', { class: 'round green', onclick: () => answer(c, inc) }, icon(inc.video ? 'video' : 'phone'), h('span', {}, t('answer')))));
  document.body.append(el);
}

async function answer(c, inc) {
  clearTimeout(inc.timer);
  stopRing();
  st.incoming = null;
  sendTo(st.me.id, 'sync', { t: 'stop-ring', id: inc.id }).catch(() => {});
  const call = new Call({
    id: inc.id, peerId: inc.from, video: inc.video, iceServers: await iceServers(),
    signal: (p, dev) => sendTo(inc.from, 'sig', p, { only: dev || inc.fromDevice, ring: ringHint(p) }).catch(() => {}),
  });
  st.call = call;
  $('.call')?.remove();
  callScreen(c, call, false);
  try { await call.accept(inc.sdp, inc.fromDevice); } catch (e) { console.warn(e); toast(t('mic_denied')); call.finish('failed', true); }
}

// Video calls: the small picture can be dragged anywhere and snaps to the nearest corner;
// tapping it swaps the big and small pictures; tapping the big one hides/shows the buttons.
function movablePip(el, localV, remoteV) {
  let drag = null;
  const small = () => (el.classList.contains('swap') ? remoteV : localV);
  const place = (v, x, y) => { v.style.setProperty('--px', x + 'px'); v.style.setProperty('--py', y + 'px'); };
  const snap = (v) => {
    const r = v.getBoundingClientRect(), W = el.clientWidth, H = el.clientHeight, m = 16;
    const top = Math.max(m, parseInt(getComputedStyle(el).paddingTop) - 20);
    const x = r.left + r.width / 2 < W / 2 ? m : W - r.width - m;
    const y = r.top + r.height / 2 < H / 2 ? top : H - r.height - 150;
    place(v, x, y);
  };
  const down = (e) => {
    const v = e.currentTarget;
    if (v !== small()) return;
    const r = v.getBoundingClientRect();
    drag = { v, id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top, x0: e.clientX, y0: e.clientY, moved: false };
    v.setPointerCapture(e.pointerId); v.classList.add('dragging');
  };
  const move = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 6) drag.moved = true;
    const r = drag.v.getBoundingClientRect();
    place(drag.v, Math.min(el.clientWidth - r.width, Math.max(0, e.clientX - drag.dx)), Math.min(el.clientHeight - r.height, Math.max(0, e.clientY - drag.dy)));
  };
  const up = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { v, moved } = drag; drag = null;
    v.classList.remove('dragging');
    if (moved) return snap(v);
    if (!el.classList.contains('has-video')) return;
    // Tap: swap which picture is big; the new small one takes the old one's corner.
    const r = v.getBoundingClientRect();
    el.classList.toggle('swap');
    const now = small();
    for (const x of [localV, remoteV]) x.classList.toggle('pip', x === now), x.classList.toggle('full', x !== now);
    place(now, r.left, r.top);
  };
  for (const v of [localV, remoteV]) {
    v.addEventListener('pointerdown', down); v.addEventListener('pointermove', move);
    v.addEventListener('pointerup', up); v.addEventListener('pointercancel', up);
    v.addEventListener('click', () => { if (v.classList.contains('full') && el.classList.contains('has-video')) el.classList.toggle('bare'); });
  }
}

function callScreen(c, call, outgoing) {
  $('.call')?.remove();
  const remoteV = h('video', { class: 'remote full', autoplay: true, playsinline: true });
  const sharpC = h('canvas', { class: 'remote-sharp', 'aria-hidden': 'true' });
  let stopSharpen = null;
  const localV = h('video', { class: 'local pip', autoplay: true, playsinline: true, muted: true });
  localV.muted = true;
  const remoteA = h('audio', { autoplay: true });
  const status = h('p', { class: 'status' }, t(outgoing ? 'calling' : 'connecting'));
  const quality = h('i', { class: 'q' });
  const lineInfo = h('small', { class: 'line-info', dir: 'ltr' });
  const timer = h('b', { class: 'timer' });
  let tick;
  const top = h('div', { class: 'call-top' }, h('small', {}, icon('lock'), t('e2e_short')), avatar(c, 112), h('h2', {}, c.name), status, timer);
  const btn = (ic, label, fn, cls = '') => h('button', { class: 'round ' + cls, onclick: fn, 'aria-label': label }, icon(ic), h('span', {}, label));
  // Speaker (the Android app only: a web page cannot switch between earpiece and loudspeaker).
  const A = window.KovoAndroid;
  let speakerOn = !!call.video;
  const setSpeaker = () => { try { A.setSpeaker(speakerOn); } catch { /* old app */ } };
  const spkB = A?.setSpeaker ? btn('speaker', t('speaker'), () => { speakerOn = !speakerOn; spkB.classList.toggle('on', speakerOn); setSpeaker(); }) : null;
  spkB?.classList.toggle('on', speakerOn);
  if (spkB) setSpeaker();
  // Minimize: back to the chats while the call goes on; the green bar brings it back.
  const miniTime = h('b', {});
  const miniBar = h('button', { class: 'mini-bar', onclick: () => el.classList.remove('mini') }, icon(call.video ? 'video' : 'phone'), h('span', {}, t('back_to_call'), ' · ', c.name), miniTime);
  const miniB = h('button', { class: 'call-mini-btn', 'aria-label': t('minimize'), title: t('minimize'), onclick: () => el.classList.add('mini') }, icon('mini'));
  const weak = h('div', { class: 'call-weak' }, t('video_paused'));
  const muteB = btn('mic', t('mute'), () => { const m = call.toggleMute(); muteB.classList.toggle('on', m); muteB.firstChild.replaceWith(icon(m ? 'micoff' : 'mic')); });
  const camB = btn('video', t('camera'), () => { const off = call.toggleCamera(); camB.classList.toggle('on', off); camB.firstChild.replaceWith(icon(off ? 'camoff' : 'video')); });
  const flipB = btn('flip', t('flip'), async () => {
    flipB.disabled = true;
    try { if (!(await call.flip())) toast(t('flip_fail')); } catch { toast(t('flip_fail')); }
    localV.classList.toggle('rear', call.facing === 'environment');   // the back camera is not shown mirrored
    flipB.disabled = false;
  });
  const lowB = btn('leaf', t('low_data'), () => { call.setLowData(!call.low); lowB.classList.toggle('on', call.low); });
  const endB = btn('hangup', t('end'), () => call.hangup(), 'red');
  const el = h('div', { class: 'call' + (call.video ? ' is-video' : '') },
    h('div', { class: 'call-bg' }), remoteV, sharpC, remoteA, localV, miniB, top, quality, lineInfo, weak, miniBar,
    h('div', { class: 'call-actions panel' }, spkB, call.video ? camB : null, muteB, call.video ? flipB : null, lowB, endB));
  call.onVideoPaused = (p) => el.classList.toggle('weak', p);
  document.body.append(el);
  movablePip(el, localV, remoteV);
  if (outgoing) ring('out');
  call.onLocalStream = (s) => { localV.srcObject = s; };
  call.onRemoteStream = (s) => {
    remoteA.srcObject = s;
    if (s.getVideoTracks().length) {
      remoteV.srcObject = s; el.classList.add('has-video');
      // Sharpen a small incoming picture on this phone (beta); turns itself off if the phone is too slow.
      if (!stopSharpen && sharpenOn() && sharpenSupported()) {
        stopSharpen = startSharpen(remoteV, sharpC, {
          onState: (on) => el.classList.toggle('sharp', on),
          onSlow: () => { el.classList.remove('sharp'); toast(t('sharpen_slow')); },
        });
      }
    }
  };
  call.onQuality = (q) => { quality.className = 'q ' + q; };
  // The line, in small letters next to the dot: direct or through the relay, delay, speed, loss.
  call.onStats = (x) => { lineInfo.textContent = `${t(x.relayed ? 'line_relay' : 'line_direct')}${x.relayed && x.proto ? ' ' + x.proto.toUpperCase() : ''} · ${x.rtt} ms${x.kbps ? ' · ' + (x.kbps >= 1000 ? (x.kbps / 1000).toFixed(1) + ' Mb/s' : x.kbps + ' kb/s') : ''}${x.loss ? ' · ' + x.loss + '%' : ''}`; };
  call.onState = (s) => {
    if (s === 'connecting') { stopRing(); status.textContent = t('connecting'); }
    if (s === 'active') {
      try { window.KovoAndroid?.callState(true, !!call.video); } catch { /* not the app */ }
      stopRing(); status.textContent = '';
      const t0 = Date.now();
      tick = setInterval(() => { timer.textContent = miniTime.textContent = fmtDur(Math.floor((Date.now() - t0) / 1000)); }, 1000);
    }
  };
  call.onEnd = async (reason, dur) => {
    try { window.KovoAndroid?.callState(false, false); } catch { /* not the app */ }
    stopRing(); clearInterval(tick);
    stopSharpen?.(); stopSharpen = null;
    status.textContent = t(reason === 'busy' ? 'call_busy' : reason === 'declined' ? 'call_declined' : reason === 'failed' ? 'call_failed' : reason === 'no_answer' ? 'no_answer' : 'call_ended');
    if (reason === 'busy') tone([480, 620], 0.4, 0.05);
    st.call = null;
    el.classList.remove('mini');
    await addLocal(c.id, { t: 'call', video: call.video, mine: outgoing, reason: dur ? 'ended' : reason, dur });
    if (st.tab === 'calls') renderList();
    setTimeout(() => el.remove(), 1200);
  };
}

window.addEventListener('beforeunload', () => { st.call?.hangup(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && st.active) {
    const c = st.chats.get(st.active);
    if (c?.unread) { c.unread = 0; S.putChat(c); renderList(); }
  }
});

boot();
