// One-time link (15 minutes) that lets the Super Admin add the FIRST security key.
// Run on the server only:  node scripts/admin-enroll.js
import path from 'node:path';
import { config } from '../lib/config.js';
import { openDb, run, audit } from '../lib/db.js';
import { rid, sha256 } from '../lib/util.js';

openDb(path.join(config.dataDir, 'kovo.db'));
const email = [...config.superAdmins][0];
if (!email) { console.error('SUPER_ADMIN_EMAILS is empty in .env'); process.exit(1); }
const token = rid(32), t = Date.now();
run('INSERT INTO login_links (token_hash, email, created_at, expires_at) VALUES (?,?,?,?)', sha256(token), 'enroll:' + email, t, t + 15 * 60_000);
audit(null, 'admin_enroll_link', email);
console.log(`Sign in with ${email}, then open within 15 minutes, from an allowed country (${[...config.adminCountries].join(', ')}):`);
console.log(`${config.publicUrl}/admin#enroll=${token}`);
