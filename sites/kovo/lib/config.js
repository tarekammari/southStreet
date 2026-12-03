import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Every setting comes from the environment (.env), so the same code runs on any server:
// moving KOVO = copy DATA_DIR + .env, run deploy/install.sh, point DNS (see deploy/MOVING.md).
const env = process.env;
const publicUrl = (env.PUBLIC_URL || 'http://localhost:3400').replace(/\/+$/, '');
const u = new URL(publicUrl);
const list = (v) => String(v || '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);

export const config = {
  appName: env.APP_NAME || 'KOVO',
  port: Number(env.PORT || 3400),
  host: env.HOST || '127.0.0.1',
  publicUrl,
  origin: u.origin,
  baseHost: u.host.toLowerCase(),
  rpId: u.hostname.toLowerCase(),
  secure: u.protocol === 'https:',
  production: env.NODE_ENV === 'production',
  dataDir: env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'),
  googleClientId: env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
  // E-mail sign-in links (any SMTP account: Gmail app password, Brevo, Resend, Zoho...). Empty = no e-mail sign-in.
  smtpHost: env.SMTP_HOST || '',
  smtpPort: Number(env.SMTP_PORT || 465),
  smtpTls: env.SMTP_TLS ? env.SMTP_TLS === '1' : Number(env.SMTP_PORT || 465) === 465,   // TLS from the start (465) or STARTTLS (587)
  smtpUser: env.SMTP_USER || '',
  smtpPass: env.SMTP_PASS || '',
  mailFrom: env.MAIL_FROM || env.SMTP_USER || '',
  // Exactly the e-mail(s) allowed to become Super Admin. Nothing in the app can add one.
  superAdmins: new Set(list(env.SUPER_ADMIN_EMAILS).map((s) => s.toLowerCase())),
  // Countries (ISO codes) the Super Admin dashboard can be opened from. Empty = refuse everywhere.
  adminCountries: new Set(list(env.ADMIN_COUNTRIES || 'DZ').map((s) => s.toUpperCase())),
  geoFile: env.GEO_FILE || '',
  secret: env.APP_SECRET || crypto.randomBytes(32).toString('hex'),
  devLogin: env.DEV_LOGIN === '1' && env.NODE_ENV !== 'production',
  turnUrls: list(env.TURN_URLS),
  turnSecret: env.TURN_SECRET || '',
  termsVersion: Number(env.TERMS_VERSION || 1),
  // Sealed envelopes nobody collected are dropped after this many days; encrypted files too.
  inboxDays: Number(env.INBOX_DAYS || 30),
  maxBlobMb: Number(env.MAX_BLOB_MB || 25),
  // Firebase service account (JSON) for ringing / alerting the Android app. Default: <data>/secrets/firebase-service-account.json
  firebaseServiceAccount: env.FIREBASE_SERVICE_ACCOUNT || '',
  // The Android app: package name, and the SHA-256 of its signing certificate (lets e-mail sign-in links open the app).
  androidPackage: env.ANDROID_PACKAGE || 'tech.zayd1.kovo',
  androidCertSha256: list(env.ANDROID_CERT_SHA256),
};
