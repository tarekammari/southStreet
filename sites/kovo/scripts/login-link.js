// One-time sign-in link (15 minutes), made on the server:  node scripts/login-link.js someone@example.com
import path from 'node:path';
import { config } from '../lib/config.js';
import { openDb } from '../lib/db.js';
import { createLoginLink } from '../lib/auth.js';

openDb(path.join(config.dataDir, 'kovo.db'));
console.log(createLoginLink(process.argv[2]));
