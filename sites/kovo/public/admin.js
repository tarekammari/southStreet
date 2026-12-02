// KOVO Super Admin dashboard. The server checks everything again on each request; this page only shows it.
const $ = (s) => document.querySelector(s);
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(3)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const when = (t) => (t ? new Date(t).toLocaleString() : '—');

async function api(path, body) {
  const r = await fetch('/api/admin/' + path, { method: body ? 'POST' : 'GET', headers: { 'x-kovo': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(d.error || r.status); e.code = d.error; e.status = r.status; e.detail = d.detail; throw e; }
  return d;
}

const enroll = new URLSearchParams(location.hash.slice(1)).get('enroll');
const root = () => $('#admin');

function gate(title, text, ...extra) {
  root().replaceChildren(h('div', { class: 'gate' }, h('div', { class: 'welcome-card' }, h('div', { class: 'logo big' }), h('h1', {}, title), h('p', { class: 'muted' }, text), ...extra)));
}

async function start() {
  const me = await fetch('/api/me').then((r) => r.json());
  if (!me.user) return gate('KOVO Admin', 'Sign in first.', h('a', { class: 'btn primary', href: '/auth/google?next=/admin' }, 'Continue with Google'));
  let s;
  try { s = await api('status'); } catch (e) {
    if (e.code === 'country_not_allowed') return gate('Closed', `The dashboard cannot be opened from this country (${e.detail}). This attempt was recorded.`);
    return gate('Not available', 'This page does not exist.');
  }
  if (s.unlocked) return dashboard();
  if (!s.keys) {
    if (!enroll) return gate('Add your security key', 'The first key needs the one-time link made on the server: node scripts/admin-enroll.js');
    return gate('Add your security key', `Country: ${s.country}. Touch your security key, Windows Hello or phone passkey.`,
      h('button', { class: 'btn primary', onclick: register }, 'Add security key'));
  }
  gate('Unlock', `Country: ${s.country}. Use your security key to open the dashboard.`, h('button', { class: 'btn primary', onclick: unlock }, 'Use security key'));
}

async function register() {
  try {
    const { publicKey: o } = await api('key/options', { mode: 'register', enroll });
    o.challenge = unb64u(o.challenge); o.user.id = unb64u(o.user.id);
    o.excludeCredentials = o.excludeCredentials.map((c) => ({ ...c, id: unb64u(c.id) }));
    const cred = await navigator.credentials.create({ publicKey: o });
    const r = cred.response;
    await api('key/register', {
      enroll, id: b64u(cred.rawId), clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.getAuthenticatorData()),
      publicKey: b64u(r.getPublicKey()), publicKeyAlgorithm: r.getPublicKeyAlgorithm(),
    });
    history.replaceState(null, '', '/admin');
    dashboard();
  } catch (e) { alert(e.code || e.message); }
}

async function unlock() {
  try {
    const { publicKey: o } = await api('key/options', { mode: 'auth' });
    o.challenge = unb64u(o.challenge);
    o.allowCredentials = o.allowCredentials.map((c) => ({ ...c, id: unb64u(c.id) }));
    const a = await navigator.credentials.get({ publicKey: o });
    const r = a.response;
    await api('key/unlock', { id: b64u(a.rawId), clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.authenticatorData), signature: b64u(r.signature) });
    dashboard();
  } catch (e) { alert(e.code || e.message); }
}

let tab = 'overview';
function dashboard() {
  const tabs = { overview: 'Overview', users: 'Users', reports: 'Reports', legal: 'Legal requests', audit: 'Security log' };
  root().replaceChildren(
    h('div', { class: 'adm-top' }, h('div', { class: 'logo sm' }), h('b', {}, 'KOVO'), h('small', {}, 'Super Admin'), h('span', { class: 'sp' }),
      h('a', { class: 'btn sm ghost', href: '/' }, 'App'),
      h('button', { class: 'btn sm ghost', onclick: async () => { await api('lock', {}); start(); } }, 'Lock')),
    h('nav', { class: 'adm-tabs' }, Object.entries(tabs).map(([k, v]) => h('button', { class: k === tab ? 'on' : '', onclick: () => { tab = k; dashboard(); } }, v))),
    h('div', { class: 'adm-body', id: 'body' }));
  ({ overview, users, reports, legal, audit })[tab]().catch((e) => { if (e.code === 'key_required') start(); else $('#body').append(h('p', { class: 'error' }, e.code || e.message)); });
}

async function overview() {
  const o = await api('overview');
  const tile = (label, v, warn) => h('div', { class: 'tile' + (warn ? ' warn' : '') }, h('small', {}, label), h('b', {}, v));
  $('#body').replaceChildren(
    h('div', { class: 'tiles' }, tile('Accounts', o.users), tile('Active (7 days)', o.active7), tile('New (7 days)', o.new7), tile('Devices', o.devices),
      tile('Online now', o.onlineUsers), tile('Open connections', o.streams), tile('Envelopes waiting', o.waiting), tile('Encrypted files (MB)', o.blobsMb),
      tile('Open reports', o.reportsOpen, o.reportsOpen > 0), tile('Security alerts (24 h)', o.alerts24, o.alerts24 > 0)),
    h('div', { class: 'card' }, h('h3', {}, 'Protection'),
      h('p', {}, `Dashboard allowed from: ${o.countries.join(', ') || 'nowhere'} · IP→country data: ${o.geo.loaded ? o.geo.ranges.toLocaleString() + ' ranges' : 'missing (dashboard closed)'}`),
      h('p', { class: 'muted' }, 'Message, photo, voice and call contents are end-to-end encrypted on the users\' devices; this server has no key to open them.')));
}

async function users() {
  const q = h('input', { placeholder: 'Search e-mail, name or id', type: 'search' });
  const box = h('div');
  const load = async () => {
    const { users } = await api('users?q=' + encodeURIComponent(q.value));
    box.replaceChildren(h('table', {}, h('tr', {}, ['Account', 'Joined', 'Last seen', 'Devices', 'Reports', 'Terms', ''].map((x) => h('th', {}, x))),
      users.map((u) => h('tr', {},
        h('td', {}, h('b', {}, u.name), h('br'), h('small', {}, u.email), h('br'), h('small', {}, u.id)),
        h('td', {}, when(u.created_at)), h('td', {}, when(u.last_seen)), h('td', {}, u.devices),
        h('td', {}, u.reports ? h('span', { class: 'pill bad' }, u.reports) : '0'), h('td', {}, 'v' + u.terms_version),
        h('td', {}, u.disabled ? h('span', {}, h('span', { class: 'pill bad' }, 'disabled'), ' ', h('button', { class: 'btn sm ghost', onclick: () => setDisabled(u, false) }, 'Enable'))
          : h('button', { class: 'btn sm ghost', onclick: () => setDisabled(u, true) }, 'Disable'),
          ' ', h('button', { class: 'btn sm ghost', onclick: () => { tab = 'legal'; dashboard(); setTimeout(() => { const i = $('#legal-user'); if (i) i.value = u.email; }, 50); } }, 'Legal export'))))));
  };
  async function setDisabled(u, off) {
    const reason = off ? prompt(`Disable ${u.email}? Reason (kept in the security log):`) : '';
    if (off && !reason) return;
    await api('users/disable', { id: u.id, disabled: off, reason });
    load();
  }
  q.oninput = () => { clearTimeout(q.t); q.t = setTimeout(load, 250); };
  $('#body').replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row-f' }, q), box));
  load();
}

async function reports() {
  const { reports } = await api('reports');
  $('#body').replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Reports from users'),
    reports.length ? h('table', {}, h('tr', {}, ['When', 'Reported', 'By', 'Reason', 'Status'].map((x) => h('th', {}, x))),
      reports.map((r) => h('tr', {}, h('td', {}, when(r.created_at)), h('td', {}, r.reported_email || r.reported_id), h('td', {}, r.reporter_email || r.reporter_id),
        h('td', {}, r.reason, r.evidence ? h('div', { class: 'evidence' }, r.evidence) : null),
        h('td', {}, h('select', { onchange: (e) => api('reports/status', { id: r.id, status: e.target.value }) },
          ['open', 'reviewed', 'actioned', 'dismissed'].map((s) => { const o = h('option', { value: s }, s); if (s === r.status) o.selected = true; return o; })))))) : h('p', { class: 'muted' }, 'No reports.')));
}

async function legal() {
  const user = h('input', { id: 'legal-user', placeholder: 'Account e-mail or id' });
  const authority = h('input', { placeholder: 'Authority (court, prosecutor, police unit)' });
  const reference = h('input', { placeholder: 'Order / case reference' });
  const out = h('div');
  $('#body').replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Answer a legal order'),
    h('p', { class: 'muted' }, 'Exports everything the server holds about one account. Each export is recorded with the authority and reference. Message and call contents are not on the server.'),
    h('div', { class: 'row-f' }, user, authority, reference, h('button', { class: 'btn primary', onclick: async () => {
      try {
        const d = await api('legal/export', { user: user.value, authority: authority.value, reference: reference.value });
        const json = JSON.stringify(d, null, 2);
        const a = h('a', { class: 'btn ghost', download: `kovo-legal-${d.account.id}-${d.request.id}.json`, href: URL.createObjectURL(new Blob([json], { type: 'application/json' })) }, 'Download JSON');
        out.replaceChildren(a, h('pre', { class: 'out' }, json));
      } catch (e) { out.replaceChildren(h('p', { class: 'error' }, e.code)); }
    } }, 'Export')), out));
}

async function audit() {
  const { audit } = await api('audit');
  const bad = (a) => /denied|canary|disabled|legal/.test(a);
  $('#body').replaceChildren(h('div', { class: 'card' }, h('h3', {}, 'Security log (append-only)'),
    h('table', {}, h('tr', {}, ['When', 'Event', 'Detail', 'IP', 'Country', 'Account'].map((x) => h('th', {}, x))),
      audit.map((a) => h('tr', {}, h('td', {}, when(a.ts)), h('td', {}, h('span', { class: 'pill' + (bad(a.action) ? ' bad' : '') }, a.action)), h('td', {}, a.detail), h('td', {}, a.ip), h('td', {}, a.country), h('td', {}, h('small', {}, a.actor || '—')))))));
}

start();
