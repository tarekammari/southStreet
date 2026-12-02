import crypto from 'node:crypto';
import { get, run, all } from './db.js';

// KOVO usernames: how people find each other without sharing an e-mail address.
// 3–20 characters, lower case: a letter first, then letters, digits, "." or "_" (not at the end, never two in a row).
// Every account gets one made from its name when it is created; the owner can change it in Settings.

const RE = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)*$/;
const RESERVED = /kovo|admin|support|official|moderator|security|system|^root$|^help$|^staff$|^team$|^null$|^undefined$/;

export function normalize(v) {
  return String(v || '').trim().replace(/^@+/, '').toLowerCase();
}

// Why a username cannot be used ('' when it can). Super admins may use reserved words.
export function problem(name, { privileged = false } = {}) {
  if (name.length < 3 || name.length > 20 || !RE.test(name)) return 'username_bad';
  if (!privileged && RESERVED.test(name)) return 'username_taken';
  return '';
}

function base(user) {
  const ascii = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  for (const cand of [ascii(user.name), ascii(String(user.email || '').split('@')[0])]) {
    let b = cand.replace(/^[0-9]+/, '').slice(0, 14);
    if (b.length >= 3 && !RESERVED.test(b)) return b;
  }
  return 'user';
}

const free = (name, exceptId = '') => !get('SELECT 1 FROM users WHERE username = ? AND id != ?', name, exceptId);

export function assignUsername(user) {
  if (user.username) return user.username;
  const b = base(user);
  let name = b.length >= 3 && free(b) ? b : '';
  for (let digits = 2; !name; digits = Math.min(digits + 1, 6)) {
    const cand = b + crypto.randomInt(10 ** (digits - 1), 10 ** digits);
    if (free(cand)) name = cand;
  }
  run('UPDATE users SET username = ? WHERE id = ? AND username IS NULL', name, user.id);
  return name;
}

export function backfillUsernames() {
  for (const u of all('SELECT * FROM users WHERE username IS NULL')) assignUsername(u);
}

export { free as usernameFree };
