import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// What the server knows, on purpose, and nothing more:
//   accounts (Google e-mail, name, photo, terms acceptance), sign-in sessions, device PUBLIC keys,
//   who added whom, and sealed envelopes waiting for a device that is offline.
// Message text, photos, voice notes and call media never reach this database readable:
// they are encrypted on the sender's device for each receiving device, and an envelope is deleted
// as soon as that device confirms it.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  picture TEXT NOT NULL DEFAULT '',
  about TEXT NOT NULL DEFAULT '',
  is_super INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  disabled_reason TEXT NOT NULL DEFAULT '',
  terms_version INTEGER NOT NULL DEFAULT 0,
  terms_at INTEGER,
  terms_ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  ua TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  via TEXT NOT NULL DEFAULT 'google',
  admin_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_links (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  ecdh_pub TEXT NOT NULL,
  sign_pub TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);

CREATE TABLE IF NOT EXISTS contacts (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, peer_id)
);

CREATE TABLE IF NOT EXISTS inbox (
  id TEXT PRIMARY KEY,
  to_device TEXT NOT NULL,
  to_user TEXT NOT NULL,
  from_user TEXT NOT NULL,
  from_device TEXT NOT NULL,
  kind TEXT NOT NULL,
  sealed TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS inbox_dev ON inbox(to_device, created_at);

CREATE TABLE IF NOT EXISTS blobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  country TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  reported_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS legal_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  authority TEXT NOT NULL,
  reference TEXT NOT NULL,
  exported_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_ts ON audit(ts);

-- The audit log can only grow.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit WHEN old.ts > (strftime('%s','now') - 400*86400) * 1000
  BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
`;

let db;
export function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON;');
  db.exec(SCHEMA);
  // Added after the first release: the username people search for.
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'username')) db.exec('ALTER TABLE users ADD COLUMN username TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username)');
  // KOVO numbers (KOVO-213-0123456789). kovo_numbers keeps every number ever issued, so none is reused.
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'kovo_number')) db.exec('ALTER TABLE users ADD COLUMN kovo_number TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_kovo_number ON users(kovo_number);
    CREATE TABLE IF NOT EXISTS kovo_numbers (number TEXT PRIMARY KEY, user_id TEXT, issued_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS push_tokens (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL DEFAULT '', platform TEXT NOT NULL DEFAULT 'android', created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS push_tokens_user ON push_tokens(user_id);`);
  return db;
}

const cache = new Map();
const stmt = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
export const get = (sql, ...a) => stmt(sql).get(...a);
export const all = (sql, ...a) => stmt(sql).all(...a);
export const run = (sql, ...a) => stmt(sql).run(...a);
export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function audit(actor, action, detail = '', ip = '', country = '') {
  run('INSERT INTO audit (ts, actor, action, detail, ip, country) VALUES (?,?,?,?,?,?)', Date.now(), actor, action, String(detail).slice(0, 500), ip, country);
}
export function backup(file) {
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
}
